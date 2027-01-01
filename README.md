# Visual Agent Workflow (B-vaw)

Dessiner ses workflows d'agents, les préparer avec Claude, et voir l'architecture d'un projet en un coup d'œil.

![Un exemple de workflow dessiné dans B-vaw](docs/exemple.svg)

C'est un plugin pour Claude Code. Il ouvre une page web sur ton ordinateur : rien n'est hébergé, et tes schémas restent chez toi.

## Ce que ça fait

- **Dessiner** : 3 blocs (agent, sous-agent, script Python) à glisser et relier, et 6 patterns prêts à remplir.
- **Brainstormer** : un clic sur un bloc, et Claude pose ses questions dans le chat, puis crée le fichier : un `.md` pour un agent, un `.py` pour un script. Un clic l'ouvre.
- **Dicter** : parler au lieu d'écrire, sans rien envoyer sur Internet.
- **Voir un projet existant** : Claude lit le code, dessine l'architecture, et chaque bloc ouvre ses fichiers.
- **Créer** : Claude prépare les fichiers du workflow, et attend un accord avant d'écrire.

| Pattern | En clair |
|---|---|
| Parallèle + synthèse | Plusieurs cherchent, un gros agent résume |
| Vérificateur | Un agent cherche les erreurs d'un autre |
| Boucle | On recommence jusqu'à ce que ce soit bon |
| Trier puis agir | Un agent envoie au bon spécialiste |
| Générer puis filtrer | Beaucoup d'idées, on garde les meilleures |
| Tournoi | Plusieurs versions s'affrontent |

## Installer

1. Installe [Claude Code](https://code.claude.com/docs) 2.1.275 ou plus et [Python](https://www.python.org/downloads/) 3.10 ou plus. Sous Windows, coche « Add python.exe to PATH » pendant l'installation de Python.
2. Dans Claude Code, tape :

   ```
   /plugin install b-vaw --marketplace Gabriel-prtt/visual-agent-workflow
   ```

3. Tape `/reload-plugins`, ou rouvre une conversation.
4. Tape `/b-vaw:b-vaw` : la page s'ouvre.

Testé sous Windows avec Python 3.14. Les tests passent aussi sous Linux ; pas encore essayé sous Mac.

Le plugin apporte deux skills : `b-vaw`, et `prompt-pro-agent` qui écrit les prompts des agents.

**Tes données restent à toi**, dans `~/.b-vaw/`, hors du plugin :
- `workflows/` : tes schémas. Pour les ranger ailleurs, écris le chemin dans `~/.b-vaw/dossier.txt` ;
- `perso.md`, facultatif : ce que Claude doit savoir de toi (tes projets, tes notes, tes règles).

**La dictée**, facultative et sous Windows seulement, demande `ffmpeg` avec le filtre `whisper` (version 8 ou plus, « full build ») et le modèle [`ggml-large-v3-turbo-q5_0.bin`](https://huggingface.co/ggerganov/whisper.cpp/tree/main) (environ 570 Mo) dans `~/.cache/whisper`.

## Utiliser

Dans Claude Code, ouvert sur n'importe quel projet :

| Commande | Effet |
|---|---|
| `/b-vaw:b-vaw` | Ouvre l'interface |
| `/b-vaw:b-vaw dessine ce projet` | Dessine l'architecture du projet, sans rien y changer |
| `/b-vaw:b-vaw refais l'architecture de ce projet` | Dessine l'existant, puis une nouvelle version à côté |

Le nom d'un skill de plugin s'écrit `/plugin:skill`. Dans la suite, `/b-vaw` désigne cette commande.

1. **Nouveau**, ou clique directement sur un **pattern**. Il s'ajoute avant le résultat, ou après le bloc sélectionné. `−` et `+` changent le nombre de sous-agents.
2. Glisse un **bloc** sur une flèche pour le mettre au milieu, ou dans le vide pour le relier toi-même en tirant le petit rond à sa droite. Une flèche vers l'arrière devient une boucle, avec une limite.
3. Clique sur un bloc : choisis son type, écris l'objectif et ton brief, puis **Bloc suivant**.
4. **Lancer le brainstorm** : la suite se passe dans le chat.
5. **Créer** : Claude montre les fichiers prévus et attend ton accord.

À savoir :
- **Jeter** : glisse un bloc sur la poubelle. **Annuler** (`Ctrl+Z`) le fait revenir.
- **Dicter** : clique sur le micro, parle (5 minutes au plus), puis **Arrêter**. L'enregistrement est effacé ensuite.
- **Fichiers** : clique sur le nom en bas d'un bloc pour lire le code ou le prompt.
- **Une seule conversation reçoit les clics**, la dernière où `/b-vaw` a été tapée.

## Comment c'est rangé

| Dossier | Contenu |
|---|---|
| `plugin/` | **Ce qui s'installe**, et rien d'autre |
| `plugin/.claude-plugin/plugin.json` | La carte d'identité du plugin : nom, version, description |
| `plugin/skills/b-vaw/` | Les consignes de Claude (`SKILL.md`), le serveur (`bvaw.py`), la dictée (`micro.py`) et la page (`interface/`) |
| `plugin/skills/prompt-pro-agent/` | Le skill qui écrit les prompts |
| `.claude-plugin/marketplace.json` | Le catalogue : il dit à Claude Code où trouver le plugin |
| `tests/` | Les tests |

## Sécurité

- Le serveur n'écoute que cet ordinateur (`127.0.0.1`), refuse les demandes d'un autre site et ne s'affiche pas dans une autre page.
- La page ne lit que les fichiers reliés à un bloc, dans le dossier du projet.
- Elle refuse les fichiers de secrets courants (`.env`, clés, `token.json`, dossier `.git`…), reconnus à leur nom. Un mot de passe écrit dans un fichier ordinaire reste visible.
- Elle ne lance jamais un fichier et ne modifie pas les projets dessinés.

## Tests

```powershell
python -m unittest discover tests
```

```powershell
node --test tests/logique.test.mjs
```

## Faire évoluer

Pour publier une nouvelle version, change `version` dans `plugin/.claude-plugin/plugin.json` : sans ça, ceux qui l'ont installé ne reçoivent pas la mise à jour. Vérifie avec `claude plugin validate ./plugin`.

## Licence

[MIT](LICENSE) : tu peux utiliser, modifier et partager ce code, en gardant la mention de licence.
