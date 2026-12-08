// Environnement de test partage.
//
// But : fournir un `localStorage` fiable sous Node >= 22.
//
// Pourquoi ce fichier est necessaire
// ----------------------------------
// Node 22+ expose un `localStorage` **global et experimental** (active par
// `--experimental-webstorage`). Vitest le copie dans le contexte global du
// test, ou il **ecrase** celui de jsdom. Node leve alors :
//
//   ExperimentalWarning: localStorage is not available because
//   --localstorage-file was not provided.
//
// et `window.localStorage` vaut `undefined`. Or l'application s'en sert pour
// les presets personnalises, le theme et la restauration des sessions.
//
// Le test d'application (2.0.9, fenetre vide) ne verrait donc pas le
// comportement reel de ces chemins. On installe ici une implementation
// conforme a l'interface Web Storage, uniquement en memoire.
//
// A retirer quand le projetREQUIRERA une version de Node ou de Vitest qui
// cesse d'interferer avec le global experimental (cf. memory.md).

if (typeof window !== "undefined" && !window.localStorage) {
  const createStore = () => {
    const map = new Map();
    return {
      getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
      setItem: (k, v) => void map.set(String(k), String(v)),
      removeItem: (k) => void map.delete(String(k)),
      clear: () => map.clear(),
      key: (i) => Array.from(map.keys())[i] ?? null,
      get length() {
        return map.size;
      },
    };
  };

  Object.defineProperty(window, "localStorage", {
    value: createStore(),
    writable: false,
    configurable: true,
  });
}

