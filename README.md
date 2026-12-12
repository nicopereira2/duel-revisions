# Duel de révisions

Un classement entre potes pour se motiver à réviser : chrono de révision, rangs (de Skibidi à LOUISE), duel de la semaine, bulletin de notes face à face et import des notes Pronote du trimestre 2.

- **Site** : `index.html` + `config.js`, hébergés sur GitHub Pages.
- **Comptes et données** : Supabase (connexion Google, tables `duel_players` et `duel_entries`).
- **Pronote** : chacun relie **son propre** compte par QR code. La connexion est gardée côté serveur, en lecture seule, et sert seulement à lire les notes.

## Mise en ligne

### 1. Connexion Google (une seule fois)

1. Va sur [console.cloud.google.com](https://console.cloud.google.com), crée un projet.
2. **API et services → Écran de consentement OAuth** : type « Externe », nom de l'appli « Duel de révisions », ton e-mail. Ajoute ton adresse Gmail et celle de ton pote dans **Utilisateurs test** (ou clique sur « Publier l'application »).
3. **Identifiants → Créer des identifiants → ID client OAuth** → « Application Web ».
   - **URI de redirection autorisés** : `https://pyachvhomcjaophwpnwy.supabase.co/auth/v1/callback`
4. Copie l'**ID client** et le **code secret du client**.
5. Dans Supabase : **Authentication → Sign In / Providers → Google** → active-le et colle l'ID et le secret.

### 2. Publier le site sur GitHub

1. Crée un dépôt (par ex. `duel-revisions`) et mets-y tous les fichiers de ce dossier.
2. **Settings → Pages** → Source : « Deploy from a branch », branche `main`, dossier `/ (root)`.
3. Ton site sera à l'adresse `https://TON-PSEUDO.github.io/duel-revisions/`.

### 3. Autoriser l'adresse du site dans Supabase

**Authentication → URL Configuration** :
- **Site URL** : `https://TON-PSEUDO.github.io/duel-revisions/`
- **Redirect URLs** : ajoute la même adresse.

## Utilisation

1. Ouvre le site, clique sur **Continuer avec Google**.
2. Entre le **code d'invitation** et ton pseudo. Sans le code, personne ne peut voir ni rejoindre le duel.
3. Dans **Bulletin**, clique sur **Relier mon Pronote** : sur un ordi, Pronote → icône du téléphone → « Générer un QR code », choisis un code à 4 chiffres, puis scanne le QR code (ou envoie une capture d'écran) et tape le code.
4. Ensuite, **Importer mes notes du trimestre 2** récupère les nouvelles notes. Celles déjà importées ne sont jamais ajoutées deux fois.

## Ce qui est dans `supabase/`

- `migrations/001_duel.sql` : tables, règles d'accès (chacun ne modifie que ses données, seuls les membres voient le duel) et temps réel. Déjà appliqué sur le projet.
- `functions/duel-pronote/` : importe les notes Pronote du joueur connecté. Déjà déployée.
- La liaison par QR code utilise la fonction `pronote-sync` qui existait déjà.

## À savoir

- La clé dans `config.js` est une clé publique (« publishable ») : elle est faite pour être visible. Ce sont les règles d'accès de la base qui protègent les données. Ne mets **jamais** de clé `sb_secret_` ou `service_role` dans ce dépôt.
- La connexion à Pronote passe par [Pawnote](https://github.com/LiterateInk/Pawnote), une bibliothèque non officielle : une mise à jour de Pronote peut la casser. Il faut parfois refaire le QR code.
- Le code d'invitation n'est pas dans ce dépôt. Seule son empreinte est stockée dans la base.
