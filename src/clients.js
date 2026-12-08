// Source unique des codes clients.
//
// Pourquoi ce module existe
// -------------------------
// Les codes étaient écrits en double : dans `SUPPORTED_CLIENTS`
// (`NewSessionForm.js`, menu « Client » du formulaire) et dans le `<select
// id='setting-client'>` de `app.js` (menu « Client par défaut »). Un seul ajout
// demandait donc deux éditions, et en oublier une laissait un réglage retomber
// silencieusement sur 4.0.3. Les deux menus sont désormais générés ici.
//
// Contrainte : ces codes ne sont pas libres. Le moteur résout `-c <code>` vers
// un fichier `static/<code>.json` embarqué (`//go:embed` dans le dépôt moteur) ;
// un code inconnu du sidecar épinglé le fait sortir au démarrage. La liste doit
// donc rester le miroir exact de ce que le sidecar embarque :
// `src/clients.test.js` compare ce module à la sortie `-h` du binaire installé
// et échoue au moindre écart.

/**
 * Entrée du menu qui ouvre la saisie libre d'un code client (formulaire seul) :
 * la valeur tapée est résolue comme ci-dessus, jamais un Peer ID.
 */
export const CUSTOM_CLIENT_ID = 'custom';

/** Clients proposés, dans l'ordre d'affichage des menus. */
export const SUPPORTED_CLIENTS = Object.freeze([
  { id: 'qbit-4.0.3', name: 'qBittorrent 4.0.3' },
  { id: 'qbit-4.3.3', name: 'qBittorrent 4.3.3' },
  { id: 'qbit-5.3.1', name: 'qBittorrent 5.3.1' },
]);

/** Client par défaut : le premier de la liste, qui est aussi le défaut moteur. */
export const DEFAULT_CLIENT_ID = SUPPORTED_CLIENTS[0]?.id ?? '';

/**
 * Ramène un code absent des menus au client par défaut.
 *
 * Un réglage persisté peut nommer un client qui n'est plus proposé (retiré
 * parce que le sidecar épinglé ne l'embarque pas, ou liste modifiée depuis).
 * Sans ce repli, le menu des Paramètres s'ouvrait sur une sélection vide et
 * « Enregistrer » persistait justement cette chaîne vide.
 */
export function resolveClientId(id) {
  return SUPPORTED_CLIENTS.some((client) => client.id === id) ? id : DEFAULT_CLIENT_ID;
}

/**
 * Balises `<option>` des deux menus.
 *
 * @param {{ selected?: string, includeCustom?: boolean }} [options]
 *   `selected` : code à présélectionner (réglage persisté) ;
 *   `includeCustom` : ajoute l'entrée « ID personnalise... » (formulaire seul).
 * @returns {string} les `<option>` concaténées, prêtes à insérer dans un `<select>`.
 */
export function clientOptionsHtml({ selected, includeCustom = false } = {}) {
  const entries = includeCustom
    ? [...SUPPORTED_CLIENTS, { id: CUSTOM_CLIENT_ID, name: 'ID personnalise...' }]
    : SUPPORTED_CLIENTS;

  return entries
    .map((client) => {
      const isSelected = client.id === selected ? ' selected' : '';
      return `<option value="${client.id}"${isSelected}>${client.name}</option>`;
    })
    .join('');
}
