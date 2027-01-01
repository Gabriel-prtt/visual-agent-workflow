import * as L from "./logique.js";

const $ = (id) => document.getElementById(id);
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const svg = $("schema"), panneau = $("panneau");
const MODELES = { inherit: "Celui de ta session", haiku: "Haiku (léger)", sonnet: "Sonnet", opus: "Opus", fable: "Fable" };

let w = null;          // le workflow ouvert
let base = null;       // sa dernière version connue du serveur
let choisi = null;     // { type: "bloc" | "lien", id }
let vue = { x: 0, y: 0, k: 1 };
let etat = { ecoute: false, en_cours: null, file: [] };
let passe = [], derniereNote = { cle: null, quand: 0 };
let geste = null;      // glisser en cours
let enAttente = null;  // le pattern cliqué avant que le workflow existe
let minuteur = null, envoi = null;

// --- serveur ---
async function api(methode, chemin, corps) {
  const r = await fetch(`/api/${chemin}`, { method: methode, headers: { "Content-Type": "application/json" }, body: corps === undefined ? undefined : JSON.stringify(corps) });
  const contenu = await r.json();
  if (!r.ok) throw Object.assign(new Error(contenu.erreur), { code: r.status });
  return contenu;
}
let finMessage;
function dire(texte) {
  $("message").textContent = texte;
  $("message").hidden = false;
  clearTimeout(finMessage);
  finMessage = setTimeout(() => { $("message").hidden = true; }, 5000);
}
const modifie = () => w && JSON.stringify(w) !== JSON.stringify(base);

function enregistrer() {
  clearTimeout(minuteur);
  envoi = (envoi || Promise.resolve()).then(async () => {
    for (let essai = 0; essai < 4 && modifie(); essai++) {
      const envoye = structuredClone(w);
      try {
        const { revision } = await api("PUT", `workflows/${w.slug}`, envoye);
        if (w.slug !== envoye.slug) return;
        w.revision = revision;
        base = { ...envoye, revision };
      } catch (e) {
        if (e.code !== 409) throw e;
        recevoir(await api("GET", `workflows/${w.slug}`));
      }
    }
  });
  const resultat = envoi;
  envoi = envoi.catch(() => {});
  return resultat;
}
const plusTard = () => {
  clearTimeout(minuteur);
  minuteur = setTimeout(() => enregistrer().catch((e) => dire(`Pas enregistré : ${e.message}`)), 500);
};
function recevoir(serveur) {
  w = modifie() ? L.fusionner(base, w, serveur) : structuredClone(serveur);
  base = structuredClone(serveur);
  passe = []; // annuler après une écriture de Claude effacerait son travail
  toutDessiner();
}

// --- modifier ---
function changer(faire, cle = null) {
  const maintenant = Date.now();
  if (!cle || cle !== derniereNote.cle || maintenant - derniereNote.quand > 1200) passe.push(JSON.stringify(w));
  derniereNote = { cle, quand: maintenant };
  if (passe.length > 100) passe.shift();
  faire();
  plusTard();
}
function annuler() {
  if (!passe.length) return;
  const { revision } = w;
  w = { ...JSON.parse(passe.pop()), revision };
  derniereNote.cle = null;
  plusTard();
  toutDessiner();
}
const blocDe = (id) => w.blocs.find((x) => x.id === id);

function ajouter(modele, cible, point) {
  let crees;
  changer(() => {
    if (point) { // lâché dans le vide : un bloc libre, à relier à la main
      crees = L.greffer({ blocs: w.blocs, liens: [] }, modele);
      Object.assign(blocDe(crees[0]), point);
    } else {
      crees = L.greffer(w, modele, cible);
      L.ranger(w);
    }
  });
  // Après un pattern, rien n'est sélectionné : le pattern suivant se met à la suite, avant le résultat.
  choisir(modele.blocs.length === 1 ? { type: "bloc", id: crees[0] } : null);
  if (!point) cadrer();
}
function supprimer() {
  if (!choisi) return;
  if (choisi.type === "bloc" && L.estFixe(blocDe(choisi.id))) return dire("Le départ et le résultat restent toujours là.");
  changer(() => {
    if (choisi.type === "bloc") L.supprimerBloc(w, choisi.id);
    else w.liens = w.liens.filter((l) => l.id !== choisi.id);
  });
  choisir(null);
  dire("Jeté. « Annuler » le fait revenir.");
}
function choisir(quoi) {
  fermerMenu();
  choisi = quoi;
  panneau.classList.toggle("ferme", !quoi);
  toutDessiner();
}

// --- dessin (couleurs écrites en dur : l'image exportée doit être complète) ---
const couleurs = () => ({ fond: "#000000", carte: "#0e0f0f", texte: "#e9ecea", doux: "#a0a9a4", trait: "#3a403d", ia: "#aaa3f2", iaFond: "#2a2750", py: "#5dcaa5", pyFond: "#123c31", boucle: "#f09a62", inverse: "#000000" });

const regle = document.createElement("canvas").getContext("2d");
function lignes(texte, large, police, max) {
  regle.font = police;
  const sorties = [""];
  for (const mot of texte.split(/\s+/)) {
    const essai = `${sorties.at(-1)} ${mot}`.trim();
    if (regle.measureText(essai).width <= large || !sorties.at(-1)) sorties[sorties.length - 1] = essai;
    else sorties.push(mot);
  }
  const gardees = sorties.slice(0, max);
  let fin = gardees.at(-1), coupe = sorties.length > max;
  while (fin && regle.measureText(fin + (coupe ? "…" : "")).width > large) { fin = fin.slice(0, -1); coupe = true; }
  gardees[gardees.length - 1] = fin + (coupe ? "…" : "");
  return gardees;
}
const enBrainstorm = (id) => [etat.en_cours, ...etat.file].some((d) => d?.type === "brainstorm" && d.bloc === id && d.workflow === w.slug);
const statut = (x) => enBrainstorm(x.id) ? "en brainstorm" : L.estPret(x) ? "prêt" : x.fichiers?.length ? "déjà codé" : x.objectif.trim() ? "à brainstormer" : "à remplir";

const nomCourt = (chemin) => chemin.split("/").at(-1);
function dessinFichiers(x, gauche, bas, l, c) {
  if (!x.fichiers?.length) return "";
  const reste = x.fichiers.length > 1 ? `  +${x.fichiers.length - 1}` : "";
  return `<g data-fichier="${x.id}"><title>Voir ${esc(x.fichiers.join(", "))}</title><path d="M${gauche + 1} ${bas - 26}h${l - 2}v16a9 9 0 0 1 -9 9h${-(l - 20)}a9 9 0 0 1 -9 -9z" fill="${c.trait}" fill-opacity=".45"/>
    <path d="M${gauche + 14} ${bas - 20}h6l4 4v9h-10z" fill="none" stroke="${c.texte}" stroke-width="1.4"/>
    <text x="${gauche + 31}" y="${bas - 9}" font-size="12" fill="${c.texte}" text-decoration="underline">${esc(lignes(nomCourt(x.fichiers[0]), l - 74, '12px "Segoe UI"', 1)[0])}</text><text x="${gauche + l - 12}" y="${bas - 9}" text-anchor="end" font-size="12" fill="${c.doux}">${reste}</text></g>`;
}
function dessinBloc(x, c) {
  const { l, h } = L.taille(x), gauche = x.x - l / 2, haut = x.y - h / 2;
  const pris = choisi?.id === x.id, vise = geste?.vise === x.id;
  const attr = `data-bloc="${x.id}" tabindex="0" role="button" aria-label="${esc(`${L.TYPES[x.type].nom} : ${x.nom}`)}" style="cursor:pointer"`;
  const port = (cx) => `<g data-port="${x.id}" style="cursor:crosshair"><circle cx="${cx}" cy="${x.y}" r="15" fill="transparent"/><circle cx="${cx}" cy="${x.y}" r="6" fill="${c.carte}" stroke="${c.doux}" stroke-width="2"/></g>`;
  if (L.estFixe(x)) return `<g ${attr}><rect x="${gauche}" y="${haut}" width="${l}" height="${h}" rx="22" fill="${c.texte}" stroke="${pris || vise ? c.ia : "none"}" stroke-width="4"/>
    <text x="${x.x}" y="${x.y + 5}" text-anchor="middle" fill="${c.fond}" font-weight="600" font-size="14">${esc(x.nom)}</text></g>${x.type === "depart" ? port(gauche + l) : ""}`;
  const py = x.type === "script", vif = py ? c.py : c.ia, pale = py ? c.pyFond : c.iaFond, plein = x.type === "agent";
  const s = statut(x), pret = s === "prêt" || s === "déjà codé";
  const contour = `rx="10" stroke="${pris || vise ? vif : c.trait}" stroke-width="${pris || vise ? 3 : 1.5}"`;
  const pile = x.nombre > 1 ? [10, 5].map((d) => `<rect x="${gauche + d}" y="${haut + d}" width="${l}" height="${h}" fill="${c.carte}" ${contour}/>`).join("") : "";
  const but = x.objectif.trim() ? lignes(x.objectif, l - 26, '12px "Segoe UI"', 2) : ["Sans objectif"];
  return `<g ${attr}>${pile}<rect x="${gauche}" y="${haut}" width="${l}" height="${h}" fill="${c.carte}" ${contour}/>
    <path d="M${gauche + 10} ${haut}h${l - 20}a10 10 0 0 1 10 10v18h${-l}v-18a10 10 0 0 1 10 -10z" fill="${plein ? vif : pale}"/>
    <text x="${gauche + 13}" y="${haut + 19}" font-size="13.5" font-weight="600" fill="${plein ? c.inverse : c.texte}">${esc(lignes(x.nom, l - (x.nombre > 1 ? 84 : 48), '600 13.5px "Segoe UI"', 1)[0])}</text>
    ${x.nombre > 1 ? `<text x="${gauche + l - 32}" y="${haut + 19}" text-anchor="end" font-size="13" font-weight="600" fill="${plein ? c.inverse : vif}">×${x.nombre}</text>` : ""}
    <circle cx="${gauche + l - 17}" cy="${haut + 14}" r="5" fill="${pret ? (plein ? c.inverse : vif) : "none"}" stroke="${plein ? c.inverse : vif}" stroke-width="2"><title>${s}</title></circle>
    ${but.map((t, i) => `<text x="${gauche + 13}" y="${haut + 46 + i * 16}" font-size="12" fill="${c.doux}">${esc(t)}</text>`).join("")}${dessinFichiers(x, gauche, haut + h, l, c)}</g>${port(gauche + l)}`;
}
function traceLien(l, bas) {
  const a = blocDe(l.de), z = blocDe(l.vers), ta = L.taille(a), tz = L.taille(z);
  if (l.retour && (a.ligne || 0) > (z.ligne || 0)) { // la boucle remonte : elle passe entre les deux lignes
    const sens = z.x < a.x ? -1 : 1, r = Math.min(12, Math.abs(z.x - a.x) / 2);
    const m = Math.min(...w.blocs.filter((x) => x.ligne === a.ligne).map((x) => x.y - L.taille(x).h / 2)) - 54;
    return { d: `M${a.x} ${a.y - ta.h / 2}V${m + r}Q${a.x} ${m} ${a.x + sens * r} ${m}H${z.x - sens * r}Q${z.x} ${m} ${z.x} ${m - r}V${z.y + tz.h / 2 + 9}`, x: (a.x + z.x) / 2, y: m };
  }
  if (l.retour) {
    const y0 = a.y + ta.h / 2, y1 = z.y + tz.h / 2, sens = z.x < a.x ? -1 : 1, r = Math.min(12, Math.abs(z.x - a.x) / 2);
    return { d: `M${a.x} ${y0}V${bas - r}Q${a.x} ${bas} ${a.x + sens * r} ${bas}H${z.x - sens * r}Q${z.x} ${bas} ${z.x} ${bas - r}V${y1 + 9}`, x: (a.x + z.x) / 2, y: bas };
  }
  if ((a.ligne || 0) < (z.ligne || 0) && z.x < a.x + 100) { // passage à la ligne suivante
    const d = a.x + ta.l / 2, g = z.x - tz.l / 2, r = 12;
    const m = Math.min(...w.blocs.filter((x) => x.ligne === z.ligne).map((x) => x.y - L.taille(x).h / 2)) - 28;
    return { d: `M${d + 6} ${a.y}h14q${r} 0 ${r} ${r}V${m - r}q0 ${r} ${-r} ${r}H${g - 20}q${-r} 0 ${-r} ${r}V${z.y - r}q0 ${r} ${r} ${r}H${g - 9}`, x: (d + g) / 2, y: m };
  }
  const x0 = a.x + ta.l / 2 + 6, x1 = z.x - tz.l / 2 - 9, t = Math.max(30, Math.abs(x1 - x0) / 2);
  return { d: `M${x0} ${a.y}C${x0 + t} ${a.y} ${x1 - t} ${z.y} ${x1} ${z.y}`, x: (x0 + x1) / 2, y: (a.y + z.y) / 2 };
}
function dessinLiens(c) {
  let rang = 0;
  return w.liens.map((l) => {
    let bas = 0;
    if (l.retour) {
      const [g, d] = [blocDe(l.de).x, blocDe(l.vers).x].sort((p, q) => p - q);
      bas = Math.max(...w.blocs.filter((x) => x.x >= g - 100 && x.x <= d + 100 && (blocDe(l.de).ligne !== blocDe(l.vers).ligne || x.ligne === blocDe(l.de).ligne)).map((x) => x.y + L.taille(x).h / 2)) + 38 + 30 * rang++;
    }
    const t = traceLien(l, bas), pris = choisi?.id === l.id || geste?.lien === l.id;
    const couleur = pris ? c.ia : l.retour ? c.boucle : c.doux;
    const texte = l.retour ? `${l.texte || "boucle"}, max ${l.max || "?"}` : l.texte;
    regle.font = '12px "Segoe UI"';
    const large = texte ? regle.measureText(texte).width + 16 : 0;
    return `<g data-lien="${l.id}" tabindex="0" role="button" aria-label="Flèche de ${esc(blocDe(l.de).nom)} vers ${esc(blocDe(l.vers).nom)}" style="cursor:pointer">
      <path d="${t.d}" fill="none" stroke="transparent" stroke-width="26"/>
      <path d="${t.d}" fill="none" stroke="${couleur}" stroke-width="${pris ? 3.5 : 2}" marker-end="url(#${pris ? "f-pris" : l.retour ? "f-boucle" : "f"})"/>
      ${texte ? `<rect x="${t.x - large / 2}" y="${t.y - 11}" width="${large}" height="22" rx="6" fill="${c.fond}"/><text x="${t.x}" y="${t.y + 4}" text-anchor="middle" font-size="12" fill="${l.retour ? c.boucle : c.doux}">${esc(texte)}</text>` : ""}</g>`;
  }).join("");
}
function contenu(c) {
  const fleche = (id, couleur) => `<marker id="${id}" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L10 5L0 10z" fill="${couleur}"/></marker>`;
  return `<defs>${fleche("f", c.doux)}${fleche("f-boucle", c.boucle)}${fleche("f-pris", c.ia)}</defs>${dessinLiens(c)}${w.blocs.map((x) => dessinBloc(x, c)).join("")}`;
}
function dessiner() {
  if (!w) { svg.innerHTML = ""; return; }
  const actif = document.activeElement?.closest?.("#schema [tabindex]"), c = couleurs();
  const cle = actif && (actif.dataset.bloc ? `[data-bloc="${actif.dataset.bloc}"]` : `[data-lien="${actif.dataset.lien}"]`);
  const p = 24 * vue.k;
  svg.innerHTML = `<defs><pattern id="points" width="${p}" height="${p}" x="${vue.x}" y="${vue.y}" patternUnits="userSpaceOnUse"><circle cx="1.2" cy="1.2" r="1.1" fill="${c.trait}"/></pattern></defs>
    <rect width="100%" height="100%" fill="url(#points)"/><g font-family="'Segoe UI', system-ui, sans-serif" transform="translate(${vue.x} ${vue.y}) scale(${vue.k})">${contenu(c)}
    ${geste?.type === "relier" ? `<path d="M${geste.x0} ${geste.y0}L${geste.x} ${geste.y}" stroke="${c.ia}" stroke-width="2.5" stroke-dasharray="6 5" pointer-events="none"/>` : ""}</g>`;
  if (cle) svg.querySelector(cle)?.focus({ preventScroll: true });
  $("astuce").textContent = w.blocs.length > 2 ? "" : "Clique sur un pattern pour commencer, ou glisse un bloc sur la flèche.";
}
function limites() {
  const boites = w.blocs.map((x) => { const { l, h } = L.taille(x); return [x.x - l / 2, x.y - h / 2, x.x + l / 2, x.y + h / 2]; });
  const boucles = w.liens.filter((l) => l.retour).length;
  return { x0: Math.min(...boites.map((r) => r[0])), y0: Math.min(...boites.map((r) => r[1])), x1: Math.max(...boites.map((r) => r[2])), y1: Math.max(...boites.map((r) => r[3])) + (boucles ? 24 + 30 * boucles : 0) };
}
function cadrer() {
  if (!w) return;
  const b = limites(), { width, height } = svg.getBoundingClientRect();
  const k = Math.min(1.1, (width - 60) / (b.x1 - b.x0), (height - 130) / (b.y1 - b.y0));
  vue = { k: Math.max(.2, k), x: 0, y: 0 };
  vue.x = width / 2 - vue.k * (b.x0 + b.x1) / 2;
  vue.y = height / 2 - vue.k * (b.y0 + b.y1) / 2;
  dessiner();
}
function zoomer(facteur, px, py) {
  const { width, height } = svg.getBoundingClientRect();
  px ??= width / 2; py ??= height / 2;
  const k = Math.min(2.5, Math.max(.2, vue.k * facteur));
  vue = { k, x: px - (px - vue.x) * k / vue.k, y: py - (py - vue.y) * k / vue.k };
  dessiner();
}

// --- dictée ---
let dictee = null; // { etat: "ouvre" | "ecoute" | "ecrit", champ, bloc, debut }
const ICONE_MICRO = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
const dicteIci = (champ) => dictee && dictee.champ === champ && dictee.bloc === (choisi?.id ?? null);
function texteMicro(champ) {
  if (!dicteIci(champ)) return "Dicter";
  const s = Math.floor((Date.now() - dictee.debut) / 1000);
  return { ouvre: "Un instant…", ecoute: `Arrêter ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`, ecrit: "J'écris…" }[dictee.etat];
}
const boutonMicro = (champ) => `<button class="micro ${dicteIci(champ) ? dictee.etat : ""}" data-micro="${champ}" ${dictee && !(dicteIci(champ) && dictee.etat === "ecoute") ? "disabled" : ""}>${ICONE_MICRO}<span>${texteMicro(champ)}</span></button>`;
function majMicros() {
  for (const b of panneau.querySelectorAll("[data-micro]")) b.outerHTML = boutonMicro(b.dataset.micro);
}
setInterval(() => {
  if (dictee?.etat !== "ecoute") return;
  if (Date.now() - dictee.debut > 295000) return arreterDictee(); // le serveur coupe à 5 minutes
  const b = panneau.querySelector(".micro.ecoute span");
  if (b) b.textContent = texteMicro(dictee.champ);
}, 500);
async function dicter(champ) {
  if (dictee) return arreterDictee();
  dictee = { etat: "ouvre", champ, bloc: choisi?.id ?? null, debut: Date.now() };
  majMicros();
  try {
    await api("POST", "micro/demarrer", {});
    Object.assign(dictee, { etat: "ecoute", debut: Date.now() });
  } catch (e) {
    dictee = null;
    dire(`Dictée impossible : ${e.message}`);
  }
  majMicros();
}
async function arreterDictee() {
  if (dictee?.etat !== "ecoute") return;
  const { champ, bloc } = dictee;
  dictee.etat = "ecrit";
  majMicros();
  try {
    const { texte } = await api("POST", "micro/arreter", {});
    const cible = bloc ? blocDe(bloc) : w; // même si on a changé de bloc entre-temps
    if (!texte) dire("Je n'ai rien entendu. Vérifie ton micro et réessaie.");
    else if (!cible) dire("Ce bloc a été jeté : le texte dicté est perdu.");
    else {
      changer(() => { cible[champ] = [cible[champ].trimEnd(), texte].filter(Boolean).join(" "); });
      dictee = null;
      toutDessiner();
      const zone = (choisi?.id ?? null) === bloc && $(`c-${champ}`);
      if (zone) { zone.focus(); zone.setSelectionRange(zone.value.length, zone.value.length); zone.scrollTop = zone.scrollHeight; }
    }
  } catch (e) { dire(`Dictée perdue : ${e.message}`); }
  dictee = null;
  majMicros();
}
addEventListener("pagehide", () => { if (dictee) fetch("/api/micro/annuler", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: "{}" }); });

// --- panneau de droite ---
const champ = (id, label, valeur, plus = "") => `<label for="c-${id}">${label}</label><input id="c-${id}" data-champ="${id}" value="${esc(valeur)}" ${plus}>`;
const zone = (id, label, valeur, exemple = "") => `<div class="ligne"><label for="c-${id}">${label}</label>${boutonMicro(id)}</div><textarea id="c-${id}" data-champ="${id}" placeholder="${esc(exemple)}">${esc(valeur)}</textarea>`;

function dessinerPanneau() {
  const actif = panneau.contains(document.activeElement) ? document.activeElement : null;
  const garde = actif?.id && { id: actif.id, debut: actif.selectionStart, fin: actif.selectionEnd };
  const haut = panneau.scrollTop;
  panneau.innerHTML = !w ? "" : `<button id="fermer">Fermer</button>${!choisi ? panneauWorkflow() : choisi.type === "bloc" ? panneauBloc(blocDe(choisi.id)) : panneauLien(w.liens.find((l) => l.id === choisi.id))}`;
  panneau.scrollTop = haut;
  const e = garde && $(garde.id);
  if (e) { e.focus({ preventScroll: true }); if (garde.debut != null) e.setSelectionRange(garde.debut, garde.fin); }
}
function bilan() {
  const alertes = L.controler(w), appels = L.appelsMax(w);
  return `<p>${appels ? `Au maximum ${appels} appel${appels > 1 ? "s" : ""} à une IA par lancement.` : "Aucun appel à une IA pour l'instant."}</p>
    <ul class="bilan">${alertes.map((a) => `<li class="${a.niveau}"><button ${a.cible ? `data-cible="${a.cible}"` : "disabled"}>${esc(a.texte)}</button></li>`).join("") || "<li>Tout est prêt, tu peux créer.</li>"}</ul>`;
}
const panneauWorkflow = () => `<h2>Le workflow</h2>
  ${champ("nom", "Nom", w.nom, 'maxlength="60"')}
  ${zone("objectif", "Objectif", w.objectif, "À quoi il sert, ce qu'il doit rendre à la fin")}
  ${champ("projet", "Dossier du projet <small>(où créer les agents)</small>", w.projet, 'placeholder="C:\\Users\\…\\mon-projet"')}
  <div class="actions"><button data-demande="workflow">En parler avec Claude</button></div>
  <h2 style="margin-top:22px">À faire avant de créer</h2><div id="bilan">${bilan()}</div>
  <div class="actions"><button id="jeter" class="danger">Mettre à la corbeille</button></div>`;
function boutonSuivant(x) {
  const p = L.prochain(w, x.id), reste = w.blocs.filter((y) => y.id !== x.id && L.aDecrire(y)).length;
  return p ? `<button id="suivant">Bloc suivant : ${esc(p.nom)} (${reste} à décrire)</button>` : "";
}
function panneauBloc(x) {
  if (L.estFixe(x)) return `<h2>${esc(x.nom)}</h2><p>${x.type === "depart" ? "Ce que le workflow reçoit." : "Ce que le workflow rend."} Clique dessus pour ajouter un bloc. Décris-le dans l'objectif du workflow.</p>`;
  const script = x.type === "script", s = statut(x);
  return `<h2 class="genre ${x.type}">${L.TYPES[x.type].nom}, ${s}</h2>
    ${champ("nom", "Nom", x.nom, 'maxlength="50"')}
    ${zone("objectif", "Objectif", x.objectif, "En une phrase : ce qu'il fait")}
    <label for="c-type">Type</label><select id="c-type">${["agent", "sous-agent", "script"].map((t) => `<option value="${t}" ${x.type === t ? "selected" : ""}>${L.TYPES[t].nom}</option>`).join("")}</select>
    ${script ? "" : `<div class="duo"><div><label for="c-modele">Modèle</label><select id="c-modele" data-champ="modele">${Object.entries(MODELES).map(([v, n]) => `<option value="${v}" ${x.modele === v ? "selected" : ""}>${n}</option>`).join("")}</select></div>
    <div>${champ("nombre", "Copies", x.nombre, 'type="number" min="1" max="20"')}</div></div>`}
    ${zone("brief", "Ton brief <small>(lâche tout ici)</small>", x.brief, "Ce qu'il va faire, ce qu'il doit respecter, ce qu'il ne doit jamais faire…")}
    <div class="actions"><button class="fort" data-demande="brainstorm" ${s === "en brainstorm" ? "disabled" : ""}>${s === "en brainstorm" ? "Brainstorm en cours dans le chat" : L.estPret(x) ? "Reprendre le brainstorm" : "Lancer le brainstorm"}</button></div>
    <div class="actions" id="zone-suivant">${boutonSuivant(x)}</div>
    ${x.prompt.trim() ? zone("prompt", script ? "Ancienne fiche du script" : "Prompt final", x.prompt, "") : ""}
    <label for="c-chemin">Fichiers <small>(clique pour les voir)</small></label>
    <ul class="fichiers">${(x.fichiers || []).map((f) => `<li><button data-voir="${esc(f)}" title="${esc(f)}">${esc(nomCourt(f))}</button><button data-oter="${esc(f)}" aria-label="Ne plus relier ${esc(f)}">×</button></li>`).join("") || `<li>Claude ajoute ${script ? "le fichier Python" : "le fichier de l'agent"} ici après le brainstorm.</li>`}</ul>
    <input id="c-chemin" placeholder="Colle un chemin, puis Entrée">
    <div class="actions"><button id="supprimer" class="danger">Supprimer le bloc</button></div>`;
}
const panneauLien = (l) => `<h2 class="genre ${l.retour ? "boucle" : ""}">${l.retour ? "Boucle" : "Flèche"}</h2>
  <p>De « ${esc(blocDe(l.de).nom)} » vers « ${esc(blocDe(l.vers).nom)} »</p>
  ${champ("texte", l.retour ? "Quand recommencer" : "Condition <small>(facultatif)</small>", l.texte, 'maxlength="40"')}
  ${l.retour ? champ("max", "Nombre de retours maximum", l.max, 'type="number" min="1" max="20"') : ""}
  <div class="actions"><button id="supprimer" class="danger">Supprimer</button></div>`;

panneau.addEventListener("input", ({ target: e }) => {
  const nom = e.dataset.champ;
  if (!nom) return;
  const cible = !choisi ? w : choisi.type === "bloc" ? blocDe(choisi.id) : w.liens.find((l) => l.id === choisi.id);
  let valeur = e.value;
  if (e.type === "number") valeur = /^\d+$/.test(valeur) ? Math.min(20, Number(valeur)) : null;
  if (nom === "nombre") valeur = Math.max(1, valeur || 1);
  if (nom === "nom" && !choisi && !valeur.trim()) return; // un workflow garde toujours un nom
  changer(() => { cible[nom] = valeur; }, `${choisi?.id}-${nom}`);
  dessiner();
  if ($("zone-suivant")) $("zone-suivant").innerHTML = boutonSuivant(cible);
  if ($("bilan")) $("bilan").innerHTML = bilan();
  if (choisi?.type === "bloc") panneau.querySelector("h2").textContent = `${L.TYPES[cible.type].nom}, ${statut(cible)}`;
  if (nom === "nom" && !choisi) $("choix").selectedOptions[0].textContent = valeur;
});
// Ne jamais redessiner le panneau ici : on est au milieu d'un clic vers le champ ou le bouton suivant.
panneau.addEventListener("change", ({ target: e }) => {
  if (e.id === "c-type") { changer(() => L.changerType(w, choisi.id, e.value)); return toutDessiner(); }
  if (e.type === "number") e.value = (choisi.type === "bloc" ? blocDe(choisi.id) : w.liens.find((l) => l.id === choisi.id))[e.dataset.champ] ?? "";
});
panneau.addEventListener("keydown", (e) => { if (e.target.id === "c-chemin" && e.key === "Enter") { const v = e.target.value; e.target.value = ""; relierFichier(v); } });
panneau.addEventListener("click", ({ target }) => {
  const e = target.closest("button");
  if (!e) return;
  if (e.id === "fermer") panneau.classList.add("ferme");
  if (e.id === "supprimer") supprimer();
  if (e.id === "jeter") jeter();
  if (e.dataset.voir) voir(choisi.id, e.dataset.voir);
  if (e.dataset.oter) { const x = blocDe(choisi.id); changer(() => { x.fichiers = x.fichiers.filter((f) => f !== e.dataset.oter); }); toutDessiner(); }
  if (e.dataset.micro) dicter(e.dataset.micro);
  if (e.dataset.demande) demander(e.dataset.demande);
  if (e.id === "suivant") toucher(L.prochain(w, choisi.id).id);
  if (e.dataset.cible) blocDe(e.dataset.cible) ? toucher(e.dataset.cible) : choisir({ type: "lien", id: e.dataset.cible });
});

// --- petite fenêtre : agent, sous-agent ou script ? ---
const menu = $("menu");
const fermerMenu = () => { menu.hidden = true; };
function toucher(id) { // un clic sur un bloc
  const x = blocDe(id);
  if (!L.estFixe(x) && x.typeChoisi) return choisir({ type: "bloc", id });
  choisir({ type: "bloc", id });
  if (innerWidth <= 1080) panneau.classList.add("ferme"); // la fenêtre d'abord, les réglages après
  const titre = x.type === "depart" ? "Que mettre après le départ ?" : x.type === "resultat" ? "Que mettre avant le résultat ?" : `« ${x.nom} », c'est quoi ?`;
  menu.innerHTML = `<p>${esc(titre)}</p>${["agent", "sous-agent", "script"].map((t) => `<button class="piece-type ${t}" data-choix="${t}" ${x.type === t ? 'aria-current="true"' : ""}><b>${L.TYPES[t].nom}</b><small>${L.TYPES[t].aide}</small></button>`).join("")}`;
  menu.dataset.pour = id;
  menu.hidden = false;
  const s = svg.getBoundingClientRect(), { h } = L.taille(x), sx = vue.x + vue.k * x.x, sy = vue.y + vue.k * x.y;
  const dessous = sy + vue.k * h / 2 + 10, dessus = sy - vue.k * h / 2 - 10 - menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(s.width - menu.offsetWidth - 8, sx - menu.offsetWidth / 2))}px`;
  menu.style.top = `${Math.max(8, dessous + menu.offsetHeight < s.height - 8 ? dessous : Math.min(Math.max(dessus, 8), s.height - menu.offsetHeight - 8))}px`;
  (menu.querySelector("[aria-current]") || menu.querySelector("button")).focus({ preventScroll: true });
}
menu.addEventListener("click", (e) => {
  const type = e.target.closest("[data-choix]")?.dataset.choix, id = menu.dataset.pour;
  if (!type) return;
  if (L.estFixe(blocDe(id))) ajouter(L.unSeul(type), { bloc: id });
  else {
    changer(() => L.changerType(w, id, type));
    choisir({ type: "bloc", id });
  }
  $("c-objectif").focus();
});

// --- fichiers reliés ---
const lecteur = $("lecteur");
async function voir(id, chemin) {
  const x = blocDe(id), choix = chemin || x.fichiers[0];
  try {
    await enregistrer();
    const { texte, chemin: complet } = await api("GET", `workflows/${w.slug}/fichier?chemin=${encodeURIComponent(choix)}`);
    lecteur.innerHTML = `<header><h2>${esc(x.nom)}</h2><button data-montrer="${esc(choix)}">Montrer dans mes dossiers</button><button id="fermer-lecteur">Fermer</button></header>
      ${x.fichiers.length > 1 ? `<nav>${x.fichiers.map((f) => `<button data-onglet="${esc(f)}" title="${esc(f)}" ${f === choix ? 'aria-current="true"' : ""}>${esc(nomCourt(f))}</button>`).join("")}</nav>` : ""}
      <p>${esc(complet)}</p><pre tabindex="0">${texte.split("\n").map((t) => `<span>${esc(t.replace(/\r$/, "")) || " "}</span>`).join("")}</pre>`;
    lecteur.dataset.bloc = id;
    if (!lecteur.open) lecteur.showModal();
  } catch (e) { dire(`Impossible d'ouvrir ce fichier : ${e.message}`); }
}
lecteur.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (e.target === lecteur || b?.id === "fermer-lecteur") lecteur.close();
  if (b?.dataset.onglet) voir(lecteur.dataset.bloc, b.dataset.onglet);
  if (b?.dataset.montrer) api("POST", `workflows/${w.slug}/montrer`, { chemin: b.dataset.montrer }).catch((x) => dire(x.message));
});
function relierFichier(brut) {
  const racine = w.projet.replaceAll("\\", "/").replace(/\/$/, "");
  let f = brut.trim().replace(/^"|"$/g, "").replaceAll("\\", "/");
  if (racine && f.toLowerCase().startsWith(`${racine.toLowerCase()}/`)) f = f.slice(racine.length + 1);
  const x = blocDe(choisi.id);
  if (!f || x.fichiers?.includes(f)) return;
  if (!racine) return dire("Indique d'abord le dossier du projet dans les réglages du workflow.");
  if (/^([a-z]:|\/)/i.test(f)) return dire("Ce fichier n'est pas dans le dossier du projet.");
  changer(() => { x.fichiers = [...(x.fichiers || []), f]; });
  toutDessiner();
}

// --- demandes à Claude ---
async function demander(type) {
  try {
    await enregistrer();
    if (type === "creer") await api("POST", `workflows/${w.slug}/image`, { svg: image() });
    await api("POST", "demandes", { type, workflow: w.slug, bloc: choisi?.id });
    await suivre();
    dire(etat.ecoute || etat.en_cours ? "Envoyé à Claude : la suite se passe dans le chat." : "Demande gardée. Tape /b-vaw dans Claude Code pour qu'il la prenne.");
  } catch (e) { dire(`Impossible : ${e.message}`); }
}
$("creer").onclick = () => {
  const erreurs = w ? L.controler(w).filter((a) => a.niveau === "erreur") : [];
  if (!w) return;
  if (erreurs.length) { choisir(null); panneau.classList.remove("ferme"); return dire(`Pas encore : ${erreurs[0].texte}`); }
  demander("creer");
};

let suivi = false;
async function suivre() {
  if (suivi) return;
  suivi = true;
  const slug = w?.slug;
  try {
    const neuf = await api("GET", `etat${slug ? `?workflow=${slug}` : ""}`);
    if (slug !== w?.slug) return;
    const change = JSON.stringify([neuf.en_cours, neuf.file]) !== JSON.stringify([etat.en_cours, etat.file]);
    etat = neuf;
    afficherEtat();
    if (slug && neuf.revision > w.revision && !geste) {
      const serveur = await api("GET", `workflows/${slug}`);
      if (slug === w?.slug && serveur.revision > w.revision) recevoir(serveur);
    } else if (change) toutDessiner();
  } catch (e) {
    $("claude").className = "absent";
    $("claude").textContent = e.code === 404 ? "Ce workflow n'existe plus" : "Serveur fermé : tape /b-vaw dans Claude Code";
  } finally { suivi = false; }
}
function afficherEtat() {
  const attente = etat.file.length ? ` (${etat.file.length} en attente)` : "";
  const [classe, texte] = etat.en_cours ? ["occupe", `Claude s'occupe de « ${etat.en_cours.nom} » dans le chat${attente}`]
    : etat.ecoute ? ["ecoute", "Claude écoute"] : ["absent", `Claude n'écoute pas : tape /b-vaw${attente}`];
  if ($("claude").textContent !== texte) $("claude").textContent = texte;
  $("claude").className = classe;
}

// --- image ---
function image() {
  const b = limites(), c = couleurs(), garde = choisi, m = 32, l = b.x1 - b.x0 + 2 * m, h = b.y1 - b.y0 + 2 * m;
  choisi = null;
  const texte = `<svg xmlns="http://www.w3.org/2000/svg" width="${l}" height="${h}" viewBox="${b.x0 - m} ${b.y0 - m} ${l} ${h}" font-family="'Segoe UI', system-ui, sans-serif"><rect x="${b.x0 - m}" y="${b.y0 - m}" width="${l}" height="${h}" fill="${c.fond}"/>${contenu(c)}</svg>`;
  choisi = garde;
  return texte;
}
$("image").onclick = () => {
  if (!w) return;
  const i = new Image(), nom = `${w.slug}.png`;
  i.onload = () => {
    const t = document.createElement("canvas");
    t.width = i.width * 2; t.height = i.height * 2;
    t.getContext("2d").drawImage(i, 0, 0, t.width, t.height);
    const a = document.createElement("a");
    a.href = t.toDataURL("image/png"); a.download = nom; a.click();
  };
  i.onerror = () => dire("L'image n'a pas pu être créée.");
  i.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(image())}`;
};

// --- palette ---
const nombres = Object.fromEntries(Object.entries(L.PATTERNS).map(([cle, p]) => [cle, p.n || 0]));
function apercu(cle) {
  const t = L.nouveauWorkflow("x");
  L.greffer(t, L.PATTERNS[cle].construire(nombres[cle]));
  t.blocs = t.blocs.filter((x) => !L.estFixe(x));
  t.liens = t.liens.filter((l) => t.blocs.some((x) => x.id === l.de) && t.blocs.some((x) => x.id === l.vers));
  L.ranger(t);
  const de = (id) => t.blocs.find((x) => x.id === id), demi = Math.max(...t.blocs.map((x) => Math.abs(x.y))) + 48, fin = Math.max(...t.blocs.map((x) => x.x)) + 104;
  const haut = Math.max(demi, 100), bas = Math.max(...t.blocs.map((x) => x.y)) + 80;
  return `<svg viewBox="0 ${-haut} ${fin} ${haut * 2}" preserveAspectRatio="xMinYMid" aria-hidden="true">${t.liens.map((l) => {
    const a = de(l.de), z = de(l.vers);
    return l.retour ? `<path class="retour" d="M${a.x} ${a.y}V${bas}H${z.x}V${z.y}"/>` : `<path d="M${a.x} ${a.y}L${z.x} ${z.y}"/>`;
  }).join("")}${t.blocs.map((x) => `<rect class="${x.type === "script" ? "m-py" : x.type === "agent" ? "m-ia" : "m-petit"}" x="${x.x - 70}" y="${x.y - 38}" width="140" height="76" rx="14" stroke-width="7"/>`).join("")}</svg>`;
}
function dessinerPalette() {
  $("blocs").innerHTML = ["agent", "sous-agent", "script"].map((t) => `<button class="piece ${t}" data-type="${t}"><b>${L.TYPES[t].nom}</b><small>${L.TYPES[t].aide}</small></button>`).join("");
  $("patterns").innerHTML = Object.entries(L.PATTERNS).map(([cle, p]) => `<div class="pattern"><button class="piece" data-pattern="${cle}">${apercu(cle)}<b>${p.nom}</b><small>${p.aide}</small></button>
    ${p.n ? `<div class="compte"><button data-compte="${cle}" data-pas="-1" aria-label="Moins de sous-agents">−</button><span aria-label="${nombres[cle]} sous-agents">${nombres[cle]}</span><button data-compte="${cle}" data-pas="1" aria-label="Plus de sous-agents">+</button></div>` : ""}</div>`).join("");
}
const modeleDe = (e) => e.dataset.type ? L.unSeul(e.dataset.type) : L.PATTERNS[e.dataset.pattern].construire(nombres[e.dataset.pattern]);
$("palette").addEventListener("click", ({ target, detail }) => {
  const pas = target.closest("[data-compte]");
  if (pas) {
    const cle = pas.dataset.compte, d = Number(pas.dataset.pas);
    nombres[cle] = Math.min(L.PATTERNS[cle].max, Math.max(1, nombres[cle] + d));
    dessinerPalette();
    return document.querySelector(`[data-compte="${cle}"][data-pas="${d}"]`).focus();
  }
  const piece = target.closest(".piece");
  if (piece && detail === 0) poser(piece); // au clavier ; à la souris, c'est « pointerup » qui pose
});
function poser(piece, cible, point) {
  if (!w) return demanderNom(piece);
  ajouter(modeleDe(piece), cible || (choisi?.type === "bloc" ? { bloc: choisi.id } : choisi ? { lien: choisi.id } : {}), point);
}

// --- souris ---
const auSchema = (e) => { const r = svg.getBoundingClientRect(); return { x: (e.clientX - r.left - vue.x) / vue.k, y: (e.clientY - r.top - vue.y) / vue.k }; };
const sous = (e) => {
  const t = document.elementFromPoint(e.clientX, e.clientY);
  return { surScene: svg.contains(t), bloc: t?.closest?.("[data-bloc]")?.dataset.bloc || t?.closest?.("[data-port]")?.dataset.port, lien: t?.closest?.("[data-lien]")?.dataset.lien };
};
const surPoubelle = (e) => !!document.elementFromPoint(e.clientX, e.clientY)?.closest("#poubelle");
document.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || geste) return;
  if (!menu.contains(e.target)) fermerMenu();
  const piece = e.target.closest(".piece");
  if (piece) { geste = { type: "piece", piece, cx: e.clientX, cy: e.clientY }; return; }
  if (!w || !svg.contains(e.target)) return;
  const port = e.target.closest("[data-port]"), bloc = e.target.closest("[data-bloc]"), lien = e.target.closest("[data-lien]"), p = auSchema(e);
  const fichier = e.target.closest("[data-fichier]");
  if (fichier) {
    geste = { type: "fichier", id: fichier.dataset.fichier };
  } else if (port) {
    const x = blocDe(port.dataset.port);
    geste = { type: "relier", de: x.id, x0: x.x + L.TYPES[x.type].l / 2, y0: x.y, ...p };
  } else if (bloc) {
    const x = blocDe(bloc.dataset.bloc);
    geste = { type: "bloc", id: x.id, dx: x.x - p.x, dy: x.y - p.y, cx: e.clientX, cy: e.clientY };
  } else if (lien) {
    geste = { type: "lien", id: lien.dataset.lien };
  } else {
    geste = { type: "fond", x: vue.x - e.clientX, y: vue.y - e.clientY, cx: e.clientX, cy: e.clientY };
  }
});
document.addEventListener("pointermove", (e) => {
  if (!geste) return;
  if (geste.cx !== undefined && !geste.bouge) {
    if (Math.hypot(e.clientX - geste.cx, e.clientY - geste.cy) < 5) return;
    geste.bouge = true;
    if (geste.type === "bloc") changer(() => {});
    if (geste.type === "piece") {
      geste.fantome = document.body.appendChild(Object.assign(document.createElement("div"), { id: "fantome", textContent: geste.piece.querySelector("b").textContent }));
    }
  }
  const p = w && auSchema(e);
  if (geste.type === "fond") { svg.classList.add("glisse"); vue.x = geste.x + e.clientX; vue.y = geste.y + e.clientY; }
  if (geste.type === "bloc") Object.assign(blocDe(geste.id), { x: p.x + geste.dx, y: p.y + geste.dy });
  if (geste.type === "bloc") {
    $("poubelle").classList.toggle("prete", !L.estFixe(blocDe(geste.id)));
    $("poubelle").classList.toggle("visee", surPoubelle(e));
  }
  if (geste.type === "relier") { Object.assign(geste, p); const v = sous(e).bloc; geste.vise = v !== geste.de ? v : null; }
  if (geste.type === "piece") {
    Object.assign(geste.fantome.style, { left: `${e.clientX}px`, top: `${e.clientY}px` });
    const v = sous(e); geste.vise = v.bloc; geste.lien = v.lien;
  }
  dessiner();
});
document.addEventListener("pointerup", (e) => {
  if (!geste) return;
  const g = geste;
  geste = null;
  svg.classList.remove("glisse");
  g.fantome?.remove();
  $("poubelle").classList.remove("prete", "visee");
  if (g.type === "piece") {
    if (!g.bouge) return poser(g.piece);
    const v = sous(e);
    if (!v.surScene) return dessiner();
    if (v.bloc || v.lien) return poser(g.piece, v);
    return poser(g.piece, {}, w && g.piece.dataset.type ? auSchema(e) : null);
  }
  if (g.type === "bloc" && g.bouge && surPoubelle(e)) {
    if (L.estFixe(blocDe(g.id))) { annuler(); return dire("Le départ et le résultat restent toujours là."); }
    L.supprimerBloc(w, g.id); // « Annuler » revient à avant le glisser
    plusTard();
    choisir(null);
    return dire("Jeté. « Annuler » le fait revenir.");
  }
  if (g.type === "bloc") { if (g.bouge) { plusTard(); return dessiner(); } return toucher(g.id); }
  if (g.type === "fichier") return voir(g.id);
  if (g.type === "lien") return choisir({ type: "lien", id: g.id });
  if (g.type === "fond") return g.bouge ? dessiner() : choisir(null);
  const vers = sous(e).bloc;
  if (vers && vers !== g.de) {
    let id;
    changer(() => { id = L.tracerLien(w, g.de, vers); });
    if (!id) { passe.pop(); dire("Cette flèche n'est pas possible."); } else return choisir({ type: "lien", id });
  }
  dessiner();
});
document.addEventListener("pointercancel", () => { $("poubelle").classList.remove("prete", "visee"); geste?.fantome?.remove(); geste = null; if (w) dessiner(); });
svg.addEventListener("wheel", (e) => {
  e.preventDefault();
  fermerMenu();
  const r = svg.getBoundingClientRect();
  if (w) zoomer(Math.exp(-e.deltaY / 600), e.clientX - r.left, e.clientY - r.top);
}, { passive: false });
document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, textarea, select") || $("dialogue").open || lecteur.open || !w) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); annuler(); }
  if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); supprimer(); }
  if (e.key === "Escape") choisir(null);
  const cible = e.target.closest?.("[data-bloc], [data-lien]");
  if (cible && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); cible.dataset.bloc ? toucher(cible.dataset.bloc) : choisir({ type: "lien", id: cible.dataset.lien }); }
});
$("reglages").onclick = () => { choisir(null); panneau.classList.remove("ferme"); };
$("poubelle").onclick = () => choisi ? supprimer() : dire("Glisse un bloc ici, ou clique d'abord sur celui à jeter.");
$("annuler").onclick = annuler;
$("ranger").onclick = () => { if (w) { changer(() => L.ranger(w)); cadrer(); } };
$("cadrer").onclick = cadrer;
$("plus").onclick = () => w && zoomer(1.2);
$("moins").onclick = () => w && zoomer(1 / 1.2);
addEventListener("resize", () => { fermerMenu(); dessiner(); });
addEventListener("beforeunload", (e) => { if (modifie()) { enregistrer().catch(() => {}); e.preventDefault(); } });

// --- ouvrir, créer, jeter ---
function toutDessiner() {
  if (choisi && w && !(choisi.type === "bloc" ? blocDe(choisi.id) : w.liens.some((l) => l.id === choisi.id))) choisi = null;
  for (const id of ["image", "creer"]) $(id).disabled = !w;
  dessiner();
  dessinerPanneau();
}
async function ouvrir(slug) {
  if (dictee) { if (w) $("choix").value = w.slug; return dire("Termine d'abord ta dictée."); }
  if (w) await enregistrer();
  const lu = slug ? await api("GET", `workflows/${slug}`) : null;
  w = lu; base = structuredClone(lu); passe = []; choisi = null;
  const tous = await api("GET", "workflows");
  $("choix").innerHTML = tous.map((t) => `<option value="${t.slug}">${esc(t.nom)}</option>`).join("") || "<option>Aucun workflow</option>";
  if (slug) $("choix").value = slug;
  history.replaceState(null, "", slug ? `#${slug}` : "#");
  panneau.classList.add("ferme");
  if (w?.aRanger) { L.ranger(w); delete w.aRanger; plusTard(); } // dessiné par Claude : à placer
  toutDessiner();
  cadrer();
  if (!w) $("astuce").textContent = "Crée ton premier workflow avec « Nouveau ».";
}
const essayer = (promesse) => promesse.catch((e) => dire(`Impossible : ${e.message}`));
$("choix").onchange = (e) => essayer(ouvrir(e.target.value));
function demanderNom(piece = null) {
  enAttente = piece && modeleDe(piece);
  $("nom-neuf").value = ""; $("dialogue").returnValue = ""; $("dialogue").showModal(); }
$("nouveau").onclick = () => demanderNom();
$("nom-neuf").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); $("dialogue").close("oui"); } };
$("dialogue").onclose = () => {
  if ($("dialogue").returnValue !== "oui") return;
  const nom = $("nom-neuf").value.trim() || "Mon workflow";
  essayer(api("POST", "workflows", L.nouveauWorkflow(nom)).then(async (n) => {
    await ouvrir(n.slug);
    if (enAttente) ajouter(enAttente, {});
    enAttente = null;
  }));
};
async function jeter() {
  if (dictee) return dire("Termine d'abord ta dictée.");
  if (!confirm(`Mettre « ${w.nom} » à la corbeille ? Tu le retrouveras dans workflows/corbeille.`)) return;
  await essayer((async () => {
    await enregistrer();
    await api("DELETE", `workflows/${w.slug}`, {});
    w = base = null;
    await ouvrir((await api("GET", "workflows"))[0]?.slug);
  })());
}

addEventListener("hashchange", () => { const s = decodeURIComponent(location.hash.slice(1)); if (s && s !== w?.slug) essayer(ouvrir(s)); });

dessinerPalette();
essayer((async () => {
  const tous = await api("GET", "workflows"), voulu = decodeURIComponent(location.hash.slice(1));
  await ouvrir((tous.find((t) => t.slug === voulu) || tous[0])?.slug);
  suivre();
})());
setInterval(suivre, 1500);
