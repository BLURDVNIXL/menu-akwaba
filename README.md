# La Carte — Menu Akwaba

Carte interactive plein écran dédiée à un événement, conçue avec un rendu **Apple Liquid Glass**, des animations gestuelles fluides et un système de commandes séquencé connecté à **Google Sheets**.

## La Carte Nourriture

- **Les entrées – Fraîcheur des tropiques**
  - *Jardin des tropiques* (Crudités)
- **Les plats de résistance – Saveurs ensoleillées**
  - *Le poulet des îles* (Poulet braisé)
  - *Le trésor de l'océan* (Poisson braisé)
- **Les accompagnements – Escales gourmandes**
  - *Les perles d'ivoire* (Attiéké)
  - *Les douceurs dorées des tropiques* (Alloco)
  - *Les bâtonnets du soleil* (Frites)
  - *Le riz d'or des îles* (Riz safrané)

## Fonctionnalités principales

- **Fichier autonome (`index.html`)** : 15 visuels WebP détourés (plats, garnitures et décorations tropicales) et les polices `Poppins` / `Baloo 2` embarqués directement en base64.
- **Navigation fluide & gestuelle** : défilement avec parallaxe et transitions `clip-path`, navigation par flèches, onglets par catégorie, pastilles cliquables, clavier et glissement tactile avec détection de vélocité.
- **Interface Apple Liquid Glass** : matériaux translucides (`backdrop-filter: blur + saturate`), reflets spéculaires, feuilles modales adaptatives (centrée sur desktop, tiroir glissable 1:1 vers le bas sur mobile), respect de `prefers-reduced-motion`, `prefers-reduced-transparency` et WCAG 2.2.
- **Commandes storyboardées en 2 étapes** :
  1. **Entrée obligatoire** pour démarrer le service (*Prénom et Nom* + sélection rapide du *N° de table*).
  2. **Cooldown de 15 minutes** avec compte à rebours en direct (`Dispo MM:SS`), puis choix groupé **Plat de résistance + Accompagnement** envoyés ensemble.
- **Validation Google Sheets & Apps Script** : vérification tolérante aux fautes de frappe sur la liste officielle des invités (Damerau-Levenshtein + ordre libre), gestion anti-doublons (`LockService`), suivi temps réel en salle (`Commandes`) et totaux automatiques (`Cuisine`).
- **Tableau de bord Cuisine Live (`cuisine.html`)** : interface Apple Liquid Glass protégée par clé administrateur, synchronisée toutes les 10 s avec l'onglet `Commandes` (cumul des plats à préparer, filtres par statut/table, chronomètre d'attente et passage en un clic de *En attente* → *En préparation* → *Servi*).

## Structure du projet

```text
├── index.html                  # Carte menu autonome
├── cuisine.html                # Tableau de bord Cuisine Live autonome (accès admin)
├── src/
│   ├── template.html           # Source HTML / CSS / JS de la carte
│   ├── cuisine.template.html   # Source HTML / CSS / JS du tableau de bord cuisine
│   ├── fonts.css               # Polices WOFF2 embarquées
│   └── decor/                  # Stickers tropicaux sources
├── assets/                     # Visuels WebP détourés et ratios (ratios.json)
├── scripts/
│   └── build_carte.py          # Script de détourage (BFS flood-fill) et build HTML
├── google-apps-script/
│   └── Code.gs                 # Backend Google Apps Script (API + setupSheet)
└── GUIDE_GOOGLE_SHEETS.md      # Pas-à-pas d'installation et de déploiement
```

## Mise à jour rapide

Après modification de `src/template.html` (par exemple pour coller ton URL `API_URL` Google Apps Script), recompile `index.html` instantanément :

```bash
python3 scripts/build_carte.py --html-only
```

Pour consulter le pas-à-pas complet de mise en ligne avec Google Sheets, voir [GUIDE_GOOGLE_SHEETS.md](GUIDE_GOOGLE_SHEETS.md).
