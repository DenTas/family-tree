# Arbre familial

Application web d'arbre généalogique pensée pour le **smartphone** : une page HTML,
du JavaScript sans aucune dépendance, utilisable **hors ligne** et installable
sur l'écran d'accueil (PWA).

## Deux modes

| | **Mode local** (par défaut) | **Mode partagé** |
|---|---|---|
| Données | Sur le téléphone seulement | Dans une base en ligne commune (Firebase) |
| Partage | Export / import de fichiers | Tout le monde voit le même arbre, mis à jour en direct |
| Connexion | Aucune | Compte Google **ou** lien reçu par e-mail |
| Droits | — | Lecture seule, Modifie sa lignée, Modifie tout, Administrateur |
| Historique | — | Qui a modifié quoi et quand, avec annulation |

Le mode est choisi dans `config.js` : `firebase: null` = local ; une configuration Firebase = partagé.

## Fonctionnalités

- Fiche par personne : prénom, autres prénoms, nom, sexe, date et lieu de naissance, nationalité, date et lieu de décès, métier, notes.
- Dates partielles acceptées : `24/05/1952`, `05/1952` ou `1952` (les dates impossibles comme 31/02 sont refusées).
- Parenté : père, mère, conjoint(s). Enfants et frères/sœurs sont **déduits automatiquement**.
  Les listes de choix sont classées par nom de famille et ne proposent pas les liens impossibles :
  soi-même, un descendant, un frère ou une sœur, un conjoint comme parent ; un père qui est une femme (et inversement) ;
  quand les années sont connues, un parent de moins de 12 ans à la naissance ou décédé avant elle, un conjoint pas contemporain.
  Un lien déjà enregistré reste toujours affiché, même s'il paraît impossible.
- Liste avec recherche (insensible aux accents).
- **Arbre interactif** : on le déplace au doigt, on zoome à deux doigts (ou avec les boutons + / − / ⤢).
  Toucher une personne la **centre** (animation) ; la toucher à nouveau ouvre sa fiche.
  - **Filtre rapide** : on tape le début d'un nom ou d'un prénom (« jea dup » → Jean Dupont) ; les cartes qui ne
    correspondent pas s'effacent au fil de la frappe. Les personnes qui correspondent mais ne sont pas affichées
    sont proposées sous le champ : les toucher centre l'arbre sur elles.
  - **Retour** : en mode Ancêtres / Descendants, la personne d'où l'on vient reste affichée **en grisé**
    (avec le chemin qui y mène) tant qu'elle est à deux générations ou moins ; la toucher la recentre.
    Le bouton ↶ ramène à la personne précédente.
- **Boîte à outils** (bouton « Affichage ») :
  - *Entourage*, *Ancêtres* ou *Descendants* ;
  - curseur **Niveaux** : 0 = la personne seule ; 1 = conjoints, parents, frères et sœurs, enfants ;
    2 = on ajoute les personnes à deux liens (grands-parents, oncles et tantes, neveux, petits-enfants, beaux-parents…), etc.
    En mode Ancêtres / Descendants, le niveau compte les générations ;
  - informations affichées sur les cartes : photo, drapeau, croix † des personnes décédées (dans le coin de la carte),
    années, date et lieu de naissance, lieu de décès, âge, métier.
  Ces réglages sont mémorisés sur chaque téléphone.
- **Ma fiche** : l'application s'ouvre sur l'arbre centré sur la fiche de la personne connectée.
  En mode partagé, à la première connexion, l'application devine la fiche d'après le nom du compte Google
  ou l'adresse e-mail (ex. `denis.martin@…` → Denis Martin, si une seule fiche correspond) et demande confirmation ;
  sinon elle propose de choisir parmi les fiches de personnes qui peuvent être en vie (ni décédées, ni nées — ou estimées
  nées d'après leurs proches — il y a plus de 105 ans). Le choix est enregistré sur le compte : il vaut sur tous les appareils.
  On peut le changer avec « ☆ C'est moi » / « ★ Ma fiche » sur une fiche. En mode local, le réglage est propre au téléphone.
- **Couples** : dans le formulaire, chaque conjoint a une case « séparés ». Dans l'arbre : trait plein vert =
  en couple ; trait gris avec † = union terminée par un décès (déduit automatiquement) ; pointillés = séparés ;
  pointillés fins gris = parents d'un enfant sans être conjoints. À partir du 3e conjoint, le trait passe
  sous les cartes ; chaque enfant descend du trait de ses deux parents.
- **Photos** : sur la fiche d'une personne ou dans le formulaire, « 🖼️ Choisir une image » (galerie, fichiers) et,
  sur téléphone et tablette, « 📷 Prendre une photo » (ouvre directement l'appareil photo).
  La photo est recadrée en carré et réduite (≈ 20–40 Ko) pour rester légère.
- Export **JSON** et **GEDCOM 5.5.1** (format standard des logiciels de généalogie), import JSON et GEDCOM avec fusion.
  - Import GEDCOM : chaque personne du fichier est rapprochée d'une fiche existante (par l'identifiant `REFN`
    écrit par nos exports ; pour un ancien export sans `REFN`, par le numéro `@In@` vérifié par le prénom ;
    sinon par prénom, nom et date de naissance identiques). Les fiches reconnues sont mises à jour, les autres
    créées ; un résumé est demandé avant d'appliquer. Une information absente du fichier n'efface rien, et
    aucun lien n'est retiré. Les dates approximatives (`ABT 1834`…) sont ramenées à l'année ; les photos
    ne passent pas par le GEDCOM.
- Fonctionne hors connexion et s'installe sur l'écran d'accueil (« Ajouter à l'écran d'accueil »).

Mode partagé en plus :
- **Droits** : chaque membre est ajouté par son adresse e-mail (menu ⋮ → Membres et droits d'accès), avec l'un des rôles :
  - *Lecture seule* : consulte l'arbre ;
  - *Modifie sa lignée* : modifie sa propre fiche, celles de ses ancêtres et de ses descendants directs (enfants,
    petits-enfants…), y ajoute des photos, et peut ajouter des personnes ; ne supprime rien, n'importe pas, n'annule pas.
    Sa lignée part de « ma fiche », qu'il choisit à sa première connexion ; ensuite seul l'administrateur peut la changer
    (lien « changer » dans la liste des membres) ;
  - *Modifie tout* : ajoute, modifie, supprime, importe et annule ;
  - *Administrateur* : en plus, gère les membres.
  Limite : les règles du serveur ne peuvent pas parcourir l'arbre pour vérifier une lignée. Pour *Modifie sa lignée*,
  le serveur garantit qu'il ne supprime rien et ne touche pas aux membres ; la limite à sa lignée est appliquée par
  l'application. Chaque modification reste dans l'historique, que personne ne peut effacer, et l'administrateur peut l'annuler.
  Une personne connectée mais pas encore ajoutée voit « Accès en attente » et laisse automatiquement une
  **demande d'accès** : l'administrateur voit un point rouge sur le menu ⋮ et accepte la demande en un geste
  (« Lecture seule » ou « Peut modifier »). L'arbre s'ouvre alors tout seul chez la personne.
- **Carnet d'adresses** (Chrome sur Android uniquement) : « 📇 Choisir dans mes contacts » préremplit l'adresse
  d'un membre ou le nom d'une nouvelle personne. Seul le contact choisi est lu.
- **Personnes connectées** : une pastille verte dans l'en-tête indique combien de membres ont l'application
  ouverte (vous compris) ; en la touchant, on voit leurs noms (celui de leur fiche « ma fiche », sinon celui de
  leur compte Google) avec un lien vers leur fiche. Chaque appareil signale sa présence toutes les minutes tant que
  la page est visible ; une personne disparaît de la liste quand elle se déconnecte ou passe l'application en
  arrière-plan, sinon au plus tard ≈ 3 minutes après avoir fermé l'application. Aucune adresse e-mail n'est montrée.
- **Historique** (menu ⋮ → Historique) : chaque action (ajout, modification, suppression, import) est
  enregistrée avec son auteur, sa date et l'état avant/après. « Annuler cette modification » remet les fiches dans leur état d'avant
  (et devient elle-même une ligne de l'historique). L'historique ne peut être ni modifié ni effacé depuis l'application.
- Ces droits sont vérifiés **par le serveur** (`firestore.rules`), pas seulement par l'affichage :
  un membre en lecture seule ne peut pas écrire même en bricolant la page.
- Hors connexion : on peut consulter et modifier, la synchronisation se fait au retour du réseau.

## Mettre en place le mode partagé (≈ 15 minutes, une seule fois)

Les noms des menus de la console Firebase peuvent varier légèrement selon les versions.

1. **Créer le projet** : aller sur <https://console.firebase.google.com>, « Créer un projet »
   (Google Analytics n'est pas nécessaire). Le forfait gratuit *Spark* suffit.
2. **Déclarer l'application web** : sur la page du projet, bouton `</>` (Web), donner un nom,
   puis copier l'objet `firebaseConfig` affiché dans `config.js` à la place de `null` :
   ```js
   window.APP_CONFIG = {
     firebase: { apiKey: "…", authDomain: "….firebaseapp.com", projectId: "…", appId: "…" },
   };
   ```
   Ces valeurs ne sont pas secrètes (elles sont visibles dans toute page web Firebase) ; la protection vient des règles.
3. **Connexion** : *Authentication* → *Commencer* → *Sign-in method* :
   - activer **Google** ;
   - activer **Adresse e-mail/Mot de passe**, puis dans ce même fournisseur cocher **Lien envoyé par e-mail (connexion sans mot de passe)**.
   - *Authentication* → *Paramètres* → *Domaines autorisés* : ajouter l'adresse du site, par ex. `moncompte.github.io`.
4. **Base de données** : *Firestore Database* → *Créer une base de données* → choisir un emplacement en Europe
   → mode **production**. Onglet *Règles* : remplacer tout par le contenu de `firestore.rules`, puis *Publier*.
5. **Se déclarer administrateur** : *Firestore Database* → *Données* → *Commencer une collection*
   - ID de la collection : `members`
   - ID du document : votre adresse e-mail **en minuscules**
   - champ `role` (type chaîne) = `admin`
6. **Publier le site** : pousser `config.js` sur GitHub et activer GitHub Pages (voir plus bas).
7. Ouvrir le site, se connecter, puis menu ⋮ → **Membres et droits d'accès** pour ajouter la famille.
   Leur envoyer ensuite l'adresse du site.

### Limites du forfait gratuit à connaître

- **Liens de connexion par e-mail : 5 par jour pour tout le projet** sur le forfait gratuit
  (25 000 avec le forfait *Blaze*, qui demande une carte bancaire mais reste gratuit à ce niveau d'usage).
  Chaque personne n'en a besoin qu'une fois par appareil (la connexion est ensuite mémorisée) :
  pour inviter beaucoup de monde le même jour, privilégier Google pour ceux qui ont un compte, ou étaler les invitations.
  Source : [Firebase Authentication limits](https://firebase.google.com/docs/auth/limits).
- Firestore gratuit : 50 000 lectures, 20 000 écritures par jour, 1 Go stocké
  ([tarifs Firestore](https://firebase.google.com/docs/firestore/pricing)). Ouvrir l'application lit environ une fois chaque fiche :
  avec 500 personnes, cela laisse de l'ordre de 100 ouvertures par jour.
- Le lien e-mail doit être ouvert **sur l'appareil où il a été demandé** ; sinon l'application redemande l'adresse.

### Vie privée

En mode partagé, l'arbre est stocké chez Google (Firebase), accessible seulement aux adresses autorisées.
Il contient des dates de naissance de personnes vivantes : il est prudent de prévenir les personnes concernées.
Sur un téléphone partagé, se déconnecter ne supprime pas la copie hors ligne déjà téléchargée par le navigateur.

## Lancer l'application en local

```sh
python3 -m http.server 8000
# puis ouvrir http://localhost:8000
```

### Mettre le site en ligne (gratuit)

**GitHub Pages** : Settings → Pages → branche `main`, dossier `/`. Adresse : `https://<compte>.github.io/family-tree/`.
Sur le téléphone : ouvrir le lien puis « Ajouter à l'écran d'accueil ».

GitHub Pages publie le **code** publiquement (et demande un abonnement payant pour un dépôt privé).
Les données de la famille, elles, ne sont jamais dans le dépôt.

### Tests

Les règles de sécurité sont testées sur l'émulateur Firebase (nécessite Node.js et Java 21) :

```sh
npm install
npm test
```

## Structure

| Fichier | Rôle |
|---|---|
| `index.html` | Structure de la page, formulaires |
| `style.css` | Mise en page mobile, mode sombre, arbre en CSS pur |
| `app.js` | Données, parenté, rendu, export/import, GEDCOM, écrans du mode partagé |
| `config.js` | Choix du mode (local ou partagé) et configuration Firebase |
| `tree.js` | Arbre interactif : calcul de l'entourage, placement des cartes, déplacement et zoom |
| `cloud.js` | Mode partagé : connexion, synchronisation, historique, membres, photos |
| `firestore.rules` | Règles de sécurité de la base (droits, historique non modifiable) |
| `tests/` | Tests des règles sur l'émulateur Firebase |
| `manifest.webmanifest`, `icon.svg` | Installation sur l'écran d'accueil |
| `sw.js` | Service worker (fonctionnement hors ligne) |

Format d'une personne (JSON) :

```json
{ "id": "p…", "firstName": "Jean", "lastName": "Martin", "sex": "M",
  "birthDate": "1930-04-12", "birthPlace": "Lyon", "deathDate": "",
  "fatherId": "", "motherId": "", "spouseIds": ["p…"], "notes": "" }
```

## Références

- [family-chart (donatso)](https://github.com/donatso/family-chart) — bibliothèque D3 open source (MIT) pour des arbres interactifs ; candidate si l'on veut un affichage plus riche (zoom, édition dans l'arbre).
- [js-family-tree](https://github.com/c2-mrinal/js-family-tree) — alternative plus légère.
- [GEDCOM (Wikipédia)](https://en.wikipedia.org/wiki/GEDCOM) et [errata GEDCOM 5.5.1 (gedcom.io)](https://gedcom.io/gedcom551-errata/) — format d'échange : les liens passent par des enregistrements `FAM` (HUSB / WIFE / CHIL).
- [webtrees](https://webtrees.net/) et [Gramps](https://gramps-project.org/) — logiciels open source de référence, à envisager si le projet grandit (webtrees = site familial partagé avec comptes, mais nécessite un hébergement PHP).
- [Firebase Authentication – lien par e-mail](https://firebase.google.com/docs/auth/web/email-link-auth) et [connexion avec redirection sur les navigateurs bloquant le stockage tiers](https://firebase.google.com/docs/auth/web/redirect-best-practices).
- PWA : manifeste + service worker + HTTPS sont nécessaires pour l'installation et le mode hors ligne ([MDN – Progressive web apps](https://developer.mozilla.org/fr/docs/Web/Progressive_web_apps)).
