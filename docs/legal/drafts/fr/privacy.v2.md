# Politique de confidentialité

> **BROUILLON v2. Non publié, non intégré à l’application. Relecture juridique nécessaire avant publication (NFR-033, OA-2).** Les mentions entre doubles crochets `[[…]]` sont des valeurs à fournir par le propriétaire ; aucune n’a été inventée.

## 1. Responsable du traitement

Le responsable du traitement des données personnelles collectées par Truffe est :

- Nom ou raison sociale : [[OQ-5 : NOM DE L’ÉDITEUR]]
- Adresse : [[OQ-5 : ADRESSE POSTALE DE L’ÉDITEUR]]
- Contact pour la protection des données : [[OQ-3 : ADRESSE E-MAIL DE CONTACT DU SUPPORT]]

## 2. Données traitées, finalités et bases légales

| Finalité                                                                                    | Données                                                                                                                                             | Base légale                                                                 |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Créer et gérer votre compte, vous authentifier                                              | adresse e-mail, mot de passe (jamais lisible), statut du compte, dates de connexion, double authentification si activée                             | exécution du contrat (Conditions d’utilisation)                             |
| Tenir le carnet de santé de vos animaux                                                     | informations sur vos animaux, vaccins, soins, traitements, poids, documents, plans de voyage, contacts vétérinaires                                 | exécution du contrat                                                        |
| Importer vos documents avec l’intelligence artificielle                                     | documents que vous choisissez d’envoyer, informations extraites que vous confirmez                                                                  | exécution du contrat                                                        |
| Vous envoyer les messages liés au service (vérification, rappels, changement de conditions) | adresse e-mail, préférences de notification, statut de remise                                                                                       | exécution du contrat                                                        |
| Exporter vos données à votre demande                                                        | l’ensemble de vos données                                                                                                                           | exécution du contrat et obligation légale (droit d’accès et de portabilité) |
| Assurer la sécurité du service et prévenir les abus                                         | journaux de sécurité et d’audit : identifiant technique aléatoire, empreintes cryptographiques d’adresses e-mail, jamais l’adresse e-mail elle-même | intérêt légitime (sécurité du service)                                      |
| Prouver l’acceptation des documents légaux                                                  | type et version du document accepté, date                                                                                                           | exécution du contrat et obligation légale                                   |
| Prouver qu’une suppression a bien eu lieu                                                   | date de la demande, date de fin, origine de la suppression, sous forme pseudonymisée                                                                | intérêt légitime (preuve du respect de vos droits)                          |

Truffe ne vend pas vos données et ne les utilise pas à des fins publicitaires.

## 3. Sous-traitants, hébergement et transferts

| Sous-traitant | Rôle | Localisation |
| --- | --- | --- |
| Amazon Web Services EMEA SARL (Luxembourg) | hébergement, authentification, base de données, stockage de fichiers, envoi d’e-mails | données stockées en Irlande (région AWS eu-west-1) |
| Amazon Bedrock (AWS) | seul sous-traitant d’intelligence artificielle, utilisé pour l’import de documents | Union européenne (le relecteur juridique confirme les régions exactes de traitement) |
| Amazon CloudFront (AWS) | diffusion des fichiers statiques publics du site depuis des points de présence | points de présence dans le monde ; aucune donnée personnelle stockée |

Vos documents sont traités par Amazon Bedrock dans l’Union européenne et ne servent pas à entraîner de modèles. Aucun autre fournisseur d’intelligence artificielle n’est utilisé. Si le sous-traitant d’IA ou sa région de traitement changeait, vous seriez informé et devriez acquitter la notice mise à jour avant votre prochain import.

## 4. Durées de conservation

| Donnée                                                                                    | Durée                                                                                                |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Compte et données associées (animaux, soins, documents, préférences)                      | jusqu’à la suppression du compte ; effacement effectif sous 30 jours maximum                         |
| Compte inactif                                                                            | e-mail d’avertissement après 36 mois sans connexion, suppression 30 jours plus tard sauf reconnexion |
| Sauvegardes techniques                                                                    | les données supprimées disparaissent des sauvegardes sous 35 jours                                   |
| Fichier d’export de vos données                                                           | 7 jours après sa préparation, puis supprimé                                                          |
| Journaux applicatifs                                                                      | 30 jours                                                                                             |
| Acceptations des documents légaux                                                         | avec le compte                                                                                       |
| Preuve de suppression d’un compte (pseudonymisée)                                         | 3 ans                                                                                                |
| Journaux de sécurité et d’audit d’un compte supprimé (pseudonymisés, sans adresse e-mail) | 1 an maximum, au titre de l’intérêt légitime                                                         |

## 5. Vos droits

Vous disposez des droits d’accès, de rectification, d’effacement, de portabilité, de limitation et d’opposition, ainsi que du droit de retirer un consentement à tout moment.

- Accès et portabilité : demandez un export depuis Paramètres, puis Confidentialité. Le fichier est disponible sous 24 heures en général, et au plus tard sous un mois.
- Rectification : modifiez vos informations et votre adresse e-mail directement dans l’application.
- Effacement : supprimez votre compte depuis Paramètres, après avoir saisi à nouveau votre mot de passe (et un code de double authentification si activée).
- Autres demandes : écrivez à [[OQ-3 : ADRESSE E-MAIL DE CONTACT DU SUPPORT]]. Nous répondons dans un délai d’un mois.

Vous pouvez aussi introduire une réclamation auprès de la CNIL (www.cnil.fr) ou de l’autorité de protection des données de votre pays de résidence.

## 6. Cookies et stockage local

Truffe n’utilise que du stockage strictement nécessaire au fonctionnement du service. Aucun traceur, outil de mesure d’audience ou publicité tiers n’est chargé, c’est pourquoi aucun bandeau de consentement n’est affiché. Si un traceur non essentiel devait un jour être introduit, votre consentement préalable (acceptation et refus aussi visibles l’un que l’autre) serait demandé d’abord.

| Élément                                  | Support                           | Finalité                                                            | Durée                                                |
| ---------------------------------------- | --------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------- |
| Jetons de session (Amazon Cognito)       | stockage local du navigateur      | rester connecté                                                     | jusqu’à la déconnexion ou l’expiration de la session |
| `truffe.lang`                            | stockage local du navigateur      | mémoriser la langue choisie                                         | jusqu’à effacement par vous                          |
| `truffe.draft.*`                         | stockage de session du navigateur | conserver un formulaire en cours de saisie (jamais le mot de passe) | jusqu’à la fermeture de l’onglet                     |
| Caches de l’application (service worker) | cache du navigateur               | afficher l’application hors ligne et plus vite                      | jusqu’à la prochaine mise à jour de l’application    |

## 7. Sécurité

Les données sont chiffrées en transit et au repos ; l’accès est limité par compte et par rôle ; les accès du personnel sont journalisés.

## 8. Modifications

Nous pouvons modifier cette politique. Une modification importante vous est notifiée par e-mail et vous devez l’accepter à votre prochaine connexion. Les versions successives sont conservées.

## Résumé des changements par rapport à la v1

- Bandeau « brouillon ».
- Section 3 : localisation précisée (Irlande, eu-west-1), ligne CloudFront ajoutée, titre mentionnant les transferts ; régions Bedrock à confirmer.
- Conservation, droits, cookies et sécurité inchangés par rapport à la v1.

## Changement important ? (FR-029)

Proposition : **important** (identité du responsable renseignée, localisation de l’hébergement et CloudFront ajoutés). Le relecteur juridique tranche.
