# Guide d'installation Google Sheets + Mode Admin

Ce guide explique comment brancher ta carte sur **Google Sheets** en 4 étapes simples (100 % gratuit, sans serveur externe).

---

## Étape 1 — Créer le Google Sheet et coller le script

1. Crée un nouveau **Google Sheet** (ex. `Commandes Événement`).
2. Dans le menu en haut, clique sur **Extensions → Apps Script**.
3. Efface le code par défaut (`function myFunction() {}`) et colle tout le contenu de [Code.gs](file:///home/daniel/.gemini/antigravity/scratch/carte-menu/google-apps-script/Code.gs).
4. Enregistre avec `Ctrl + S`.

---

## Étape 2 — Initialiser les onglets et récupérer ta clé secrète Admin

1. Dans la barre d'outils d'Apps Script (en haut, à côté de *Exécuter*), sélectionne la fonction **`setupSheet`** puis clique sur **Exécuter**.
2. Google va te demander d'autoriser le script sur ton compte : clique sur **Examiner les autorisations** → choisis ton compte → **Paramètres avancés** → **Accéder à … (non sécurisé)** → **Autoriser**.
3. Une fois l'exécution terminée, regarde le **Journal d'exécution** en bas : il affiche ta clé secrète générée automatiquement, par exemple :
   ```text
   Installation terminée ! Clé Admin secrète (à mettre dans ?k=...): ADM-8F3A19C2
   ```
   *(Tu peux modifier cette clé à tout moment dans Apps Script : **Paramètres du projet** ⚙️ → **Propriétés du script** → `ADMIN_KEY`.)*
4. Retourne dans ton Google Sheet : les 4 onglets **`Commandes`**, **`Invités`**, **`Config`** et **`Cuisine`** ont été créés automatiquement.
   - Colle ta liste de convives dans la colonne A de l'onglet **`Invités`** (1 nom complet par ligne, à partir de la ligne 2).

---

## Étape 3 — Déployer en Application Web

1. Dans Apps Script, clique en haut à droite sur **Déployer → Nouveau déploiement**.
2. Clique sur la roue crantée ⚙️ à côté de *Sélectionner un type* → choisis **Application Web**.
3. Règle impérativement ces deux options :
   - **Exécuter en tant que** : **Moi** *(ton compte Google)*
   - **Qui a accès** : **Tout le monde** *(nécessaire pour que les téléphones des invités puissent envoyer leurs commandes sans compte Google)*
4. Clique sur **Déployer** et copie l'**URL de l'application Web** (elle ressemble à `https://script.google.com/macros/s/.../exec`).

---

## Étape 4 — Relier ta page HTML et générer tes 2 QR Codes

1. Ouvre [template.html](file:///home/daniel/.gemini/antigravity/scratch/carte-menu/src/template.html), repère la ligne :
   ```js
   const API_URL = "";
   ```
   Colle ton URL Apps Script entre les guillemets :
   ```js
   const API_URL = "https://script.google.com/macros/s/.../exec";
   ```
2. Recompile le fichier autonome en un instant :
   ```bash
   python3 /home/daniel/.gemini/antigravity/scratch/carte-menu/scripts/build_carte.py --html-only
   ```
   Cela met à jour [index.html](file:///home/daniel/.gemini/antigravity/scratch/carte-menu/index.html) et [La Carte — Nourriture.html](file:///home/daniel/Téléchargements/La%20Carte%20—%20Nourriture.html).
3. **Tes 2 QR Codes** :
   - **QR Code Invités** : pointe vers ton URL publique normale (`https://ton-site.com/`). Aucune mention de l'accès Admin n'existe pour eux.
   - **QR Code Secret Équipe / Admin** : pointe vers `https://ton-site.com/?k=TA_CLE_ADMIN` (ex. `?k=ADM-8F3A19C2`). À l'ouverture, le paramètre `?k=` disparaît immédiatement de la barre d'adresse, le cooldown est levé et le bouton **`Admin`** apparaît en haut pour ajuster le nombre de tables, ajouter des invités imprévus ou désactiver le cooldown en direct.

> **Note** : Si tu modifies `Code.gs` plus tard, pense à passer par **Déployer → Gérer les déploiements → Modifier (crayon) → Nouvelle version**, sinon l'URL continuera d'exécuter l'ancienne version.
